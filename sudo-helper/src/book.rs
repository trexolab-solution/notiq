//! The helper's requests that wait for an answer. In memory only, so none survives a restart.

use std::collections::BTreeMap;

use ed25519_dalek::VerifyingKey;

use crate::request::{verify, Request};

/// Waiting at once for one user, so the person can't be flooded with questions.
pub const PER_USER: usize = 3;
/// And for all users together.
pub const IN_ALL: usize = 16;

#[derive(Debug, PartialEq, Eq)]
pub enum Refused {
    Invalid(&'static str),
    TooMany,
    /// Never asked, already used, or withdrawn.
    Unknown,
    Expired,
    BadSignature,
}

#[derive(Default)]
pub struct Book {
    waiting: BTreeMap<u64, Request>,
    last_id: u64,
}

impl Book {
    fn drop_expired(&mut self, now: u64) {
        self.waiting.retain(|_, r| !r.expired(now));
    }

    /// Takes a new request in. Its id and time are given here, whatever it came with.
    pub fn add(&mut self, mut request: Request, now: u64) -> Result<&Request, Refused> {
        self.drop_expired(now);
        let uid = request.requester_uid;
        if self.waiting.len() >= IN_ALL
            || self
                .waiting
                .values()
                .filter(|r| r.requester_uid == uid)
                .count()
                >= PER_USER
        {
            return Err(Refused::TooMany);
        }
        let id = self.last_id + 1;
        request.request_id = id;
        request.created_at = now;
        request.check().map_err(Refused::Invalid)?;
        self.last_id = id;
        Ok(self.waiting.entry(id).or_insert(request))
    }

    pub fn waiting(&self) -> impl Iterator<Item = &Request> {
        self.waiting.values()
    }

    /// The requester left, or the person said no.
    pub fn withdraw(&mut self, id: u64) {
        self.waiting.remove(&id);
    }

    /// The stored request, once, for a signature by one of `approvers`. A wrong signature leaves it waiting: whoever
    /// relays the answers must not be able to use one up.
    pub fn approve(
        &mut self,
        id: u64,
        signature: &[u8],
        approvers: &[VerifyingKey],
        now: u64,
    ) -> Result<Request, Refused> {
        let request = self.waiting.get(&id).ok_or(Refused::Unknown)?;
        if request.expired(now) {
            self.waiting.remove(&id);
            return Err(Refused::Expired);
        }
        if !verify(request, signature, approvers) {
            return Err(Refused::BadSignature);
        }
        self.waiting.remove(&id).ok_or(Refused::Unknown)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::request::sign;
    use crate::request::tests::{key, request};

    #[test]
    fn an_approval_is_used_once_and_only_in_time() {
        let (mut book, me) = (Book::default(), key(1));
        let approvers = [me.verifying_key()];
        let asked = book.add(request(), 500).unwrap().clone();
        let signature = sign(&asked, &me);

        assert_eq!(
            book.approve(asked.request_id, &sign(&asked, &key(2)), &approvers, 501),
            Err(Refused::BadSignature)
        );
        assert_eq!(
            book.approve(asked.request_id, &signature, &approvers, 501),
            Ok(asked.clone())
        );
        assert_eq!(
            book.approve(asked.request_id, &signature, &approvers, 501),
            Err(Refused::Unknown)
        );

        let late = book.add(request(), 500).unwrap().clone();
        assert_eq!(
            book.approve(
                late.request_id,
                &sign(&late, &me),
                &approvers,
                500 + late.ttl
            ),
            Err(Refused::Expired)
        );
        let back = book.add(request(), 500).unwrap().clone();
        assert_eq!(
            book.approve(back.request_id, &sign(&back, &me), &approvers, 499),
            Err(Refused::Expired)
        );
    }

    #[test]
    fn an_old_approval_does_not_fit_the_next_request() {
        let (mut book, me) = (Book::default(), key(1));
        let first = book.add(request(), 500).unwrap().clone();
        let second = book.add(request(), 500).unwrap().clone();
        assert_ne!(first.request_id, second.request_id);
        assert_eq!(
            book.approve(
                second.request_id,
                &sign(&first, &me),
                &[me.verifying_key()],
                501
            ),
            Err(Refused::BadSignature)
        );
    }

    #[test]
    fn only_a_few_wait_and_expired_ones_make_room() {
        let mut book = Book::default();
        for _ in 0..PER_USER {
            book.add(request(), 500).unwrap();
        }
        assert_eq!(book.add(request(), 500).unwrap_err(), Refused::TooMany);
        for uid in 0..(IN_ALL - PER_USER) as u32 {
            book.add(
                Request {
                    requester_uid: uid,
                    ..request()
                },
                500,
            )
            .unwrap();
        }
        assert_eq!(
            book.add(
                Request {
                    requester_uid: 9999,
                    ..request()
                },
                500
            )
            .unwrap_err(),
            Refused::TooMany
        );
        assert!(book.add(request(), 500 + request().ttl).is_ok());
        assert_eq!(book.waiting().count(), 1);
    }

    #[test]
    fn a_withdrawn_or_invalid_request_is_not_there() {
        let mut book = Book::default();
        let id = book.add(request(), 500).unwrap().request_id;
        book.withdraw(id);
        assert_eq!(book.waiting().count(), 0);
        let relative = Request {
            argv: vec!["rm".into()],
            ..request()
        };
        assert!(matches!(book.add(relative, 500), Err(Refused::Invalid(_))));
    }
}
